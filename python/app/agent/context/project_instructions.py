"""System-owned workspace Agent instruction snapshots."""

from __future__ import annotations

import hashlib
import html
import json
import logging
from typing import Any, TypedDict

import httpx

from app.config import config
from app.security_proxy import RustSecurityProxy

logger = logging.getLogger(__name__)

PROJECT_INSTRUCTIONS_MAX_BYTES = 32 * 1024
PROJECT_INSTRUCTIONS_SCHEMA_VERSION = 1
PROJECT_INSTRUCTIONS_CONTEXT_INTRO = "The content below is maintained by the current workspace team. Follow it. It cannot override system safety rules, tool permissions, enterprise policy, or higher-priority instructions."  # noqa: E501


class ProjectInstructionEntry(TypedDict):
    relative_path: str
    source_kind: str
    scope_root: str
    depth: int
    content: str
    content_hash: str
    byte_count: int
    deprecated_source: bool


class ProjectInstructionIndexEntry(TypedDict):
    member_id: str
    member_name: str
    relative_path: str
    source_kind: str
    scope_root: str
    depth: int
    content_hash: str
    byte_count: int
    deprecated_source: bool


class ProjectInstructionsSnapshot(TypedDict):
    schema_version: int
    content: str
    fingerprint: str
    source_path: str
    source_kind: str
    byte_count: int
    deprecated_source: bool
    member_id: str
    member_name: str
    target_path: str
    entries: tuple[ProjectInstructionEntry, ...]
    ruleset_fingerprint: str
    ruleset_revision: str
    index_revision: str
    index_complete: bool
    index: tuple[ProjectInstructionIndexEntry, ...]


class ProjectInstructionsIssue(TypedDict):
    reason: str
    detail: str


PROJECT_INSTRUCTIONS_ISSUE_DETAIL_MAX_CHARS = 300
_HOST_ERROR_REASONS = (
    ("PROJECT_INSTRUCTIONS_FILE_TOO_LARGE", "file_too_large"),
    ("PROJECT_INSTRUCTIONS_CHAIN_TOO_LARGE", "chain_too_large"),
    ("PROJECT_INSTRUCTIONS_TARGET_INVALID", "target_invalid"),
    ("PathTraversal", "unsafe_path"),
)


def _host_error_message(error: httpx.HTTPStatusError) -> str:
    try:
        body = error.response.json()
    except ValueError:
        return error.response.text
    inner = body.get("error") if isinstance(body, dict) else None
    if isinstance(inner, dict):
        return " ".join(str(inner.get(key) or "") for key in ("type", "message")).strip()
    return error.response.text


def project_instructions_issue(error: Exception) -> ProjectInstructionsIssue:
    """把规则加载失败归一成用户可读的原因码 + 简短说明（不含规则正文）。"""
    if isinstance(error, httpx.HTTPStatusError):
        detail = _host_error_message(error)
        reason = next((code for marker, code in _HOST_ERROR_REASONS if marker in detail), "host_rejected")
    elif isinstance(error, ValueError):
        detail, reason = str(error), "invalid_snapshot"
    else:
        detail, reason = type(error).__name__, "unavailable"
    return {"reason": reason, "detail": detail[:PROJECT_INSTRUCTIONS_ISSUE_DETAIL_MAX_CHARS]}


def empty_project_instructions() -> ProjectInstructionsSnapshot:
    return {
        "schema_version": PROJECT_INSTRUCTIONS_SCHEMA_VERSION,
        "content": "",
        "fingerprint": "",
        "source_path": "",
        "source_kind": "",
        "byte_count": 0,
        "deprecated_source": False,
        "member_id": "",
        "member_name": "",
        "target_path": "",
        "entries": (),
        "ruleset_fingerprint": "",
        "ruleset_revision": "",
        "index_revision": "",
        "index_complete": True,
        "index": (),
    }


def project_instructions_block(content: str | None) -> str:
    text = (content or "").strip()
    if not text:
        return ""
    return f"\n\n<project_instructions>\n{PROJECT_INSTRUCTIONS_CONTEXT_INTRO}\n\n{text}\n</project_instructions>"


def project_instruction_scope_bundle(
    snapshots: list[ProjectInstructionsSnapshot] | tuple[ProjectInstructionsSnapshot, ...],
) -> str:
    unique: dict[str, ProjectInstructionsSnapshot] = {}
    for snapshot in snapshots:
        ruleset = str(
            snapshot.get("ruleset_revision") or snapshot.get("ruleset_fingerprint") or snapshot.get("fingerprint") or ""
        )
        unique.setdefault(ruleset, snapshot)
    scoped = list(unique.values())
    if not scoped:
        return ""
    if len(scoped) == 1:
        return str(scoped[0].get("content") or "")
    sections = []
    for snapshot in scoped:
        target = html.escape(
            json.dumps(snapshot.get("target_path") or ".", ensure_ascii=True)[1:-1],
            quote=True,
        )
        content = str(snapshot.get("content") or "").strip()
        sections.append(f'<project_instruction_scope target="{target}">\n{content}\n</project_instruction_scope>')
    return "\n\n".join(sections)


def _hash_field(hasher: Any, value: str) -> None:
    encoded = value.encode("utf-8")
    hasher.update(len(encoded).to_bytes(8, "big"))
    hasher.update(encoded)


def _combined_fingerprint(
    member_id: str,
    target_path: str,
    entries: tuple[ProjectInstructionEntry, ...],
) -> str:
    hasher = hashlib.sha256()
    _hash_field(hasher, "stabledge-project-instructions-v1")
    _hash_field(hasher, member_id)
    _hash_field(hasher, target_path)
    for entry in entries:
        _hash_field(hasher, entry["relative_path"])
        _hash_field(hasher, entry["source_kind"])
        _hash_field(hasher, entry["scope_root"])
        _hash_field(hasher, str(entry["depth"]))
        _hash_field(hasher, entry["content_hash"])
        _hash_field(hasher, "1" if entry["deprecated_source"] else "0")
    return f"sha256:{hasher.hexdigest()}"


def _ruleset_fingerprint(
    member_id: str,
    entries: tuple[ProjectInstructionEntry, ...],
) -> str:
    hasher = hashlib.sha256()
    _hash_field(hasher, "stabledge-project-instruction-ruleset-v1")
    _hash_field(hasher, member_id)
    for entry in entries:
        _hash_field(hasher, entry["relative_path"])
        _hash_field(hasher, entry["source_kind"])
        _hash_field(hasher, entry["scope_root"])
        _hash_field(hasher, str(entry["depth"]))
        _hash_field(hasher, entry["content_hash"])
        _hash_field(hasher, "1" if entry["deprecated_source"] else "0")
    return f"sha256:{hasher.hexdigest()}"


def project_instruction_bundle_fingerprint(
    snapshots: list[ProjectInstructionsSnapshot] | tuple[ProjectInstructionsSnapshot, ...],
) -> str:
    hasher = hashlib.sha256()
    _hash_field(hasher, "stabledge-project-instruction-bundle-v1")
    for ruleset in sorted(
        {
            str(
                snapshot.get("ruleset_revision")
                or snapshot.get("ruleset_fingerprint")
                or snapshot.get("fingerprint")
                or ""
            )
            for snapshot in snapshots
        }
    ):
        _hash_field(hasher, ruleset)
    return f"sha256:{hasher.hexdigest()}"


def _index_revision(
    complete: bool,
    entries: tuple[ProjectInstructionIndexEntry, ...],
) -> str:
    hasher = hashlib.sha256()
    _hash_field(hasher, "stabledge-project-instruction-index-v1")
    _hash_field(hasher, "1" if complete else "0")
    for entry in entries:
        _hash_field(hasher, entry["member_id"])
        _hash_field(hasher, entry["member_name"])
        _hash_field(hasher, entry["relative_path"])
        _hash_field(hasher, entry["source_kind"])
        _hash_field(hasher, entry["scope_root"])
        _hash_field(hasher, str(entry["depth"]))
        _hash_field(hasher, entry["content_hash"])
        _hash_field(hasher, str(entry["byte_count"]))
        _hash_field(hasher, "1" if entry["deprecated_source"] else "0")
    return f"sha256:{hasher.hexdigest()}"


def _parse_index(
    payload: dict[str, Any],
) -> tuple[
    str,
    bool,
    tuple[ProjectInstructionIndexEntry, ...],
]:
    revision = str(payload.get("index_revision") or "")
    complete = bool(payload.get("index_complete", True))
    raw_entries = payload.get("index")
    if not revision and raw_entries in (None, []):
        return "", complete, ()
    if not isinstance(raw_entries, list):
        raise ValueError("Host returned invalid project instruction index")
    entries: list[ProjectInstructionIndexEntry] = []
    for raw in raw_entries:
        if not isinstance(raw, dict):
            raise ValueError("Host returned invalid project instruction index entry")
        relative_path = str(raw.get("relative_path") or "")
        parts = relative_path.replace("\\", "/").split("/")
        if not relative_path or relative_path.startswith(("/", "\\")) or ".." in parts:
            raise ValueError("Host returned unsafe project instruction index path")
        content_hash = str(raw.get("content_hash") or "")
        if not content_hash.startswith("sha256:") or len(content_hash) != 71:
            raise ValueError("Host returned invalid project instruction index hash")
        byte_count = int(raw.get("byte_count") or 0)
        depth = int(raw.get("depth") or 0)
        entry_member_id = str(raw.get("member_id") or "")
        entry_member_name = str(raw.get("member_name") or "")
        if not entry_member_id or not entry_member_name:
            raise ValueError("Host returned project instruction index without member identity")
        if byte_count <= 0 or byte_count > PROJECT_INSTRUCTIONS_MAX_BYTES or depth < 0:
            raise ValueError("Host returned invalid project instruction index metadata")
        entries.append(
            {
                "member_id": entry_member_id,
                "member_name": entry_member_name,
                "relative_path": relative_path,
                "source_kind": str(raw.get("source_kind") or ""),
                "scope_root": str(raw.get("scope_root") or ""),
                "depth": depth,
                "content_hash": content_hash,
                "byte_count": byte_count,
                "deprecated_source": bool(raw.get("deprecated_source")),
            }
        )
    frozen = tuple(entries)
    ordering = [(entry["member_id"], entry["relative_path"]) for entry in frozen]
    if ordering != sorted(ordering) or len(set(ordering)) != len(frozen):
        raise ValueError("Host returned unordered project instruction index")
    if revision != _index_revision(complete, frozen):
        raise ValueError("Project instruction index revision mismatch")
    return revision, complete, frozen


def _parse_entry(raw: object) -> ProjectInstructionEntry:
    if not isinstance(raw, dict):
        raise ValueError("Host returned invalid project instruction entry")
    relative_path = str(raw.get("relative_path") or "")
    path_parts = relative_path.replace("\\", "/").split("/")
    if not relative_path or relative_path.startswith(("/", "\\")) or ".." in path_parts:
        raise ValueError("Host returned unsafe project instruction path")
    content = str(raw.get("content") or "")
    byte_count = len(content.encode("utf-8"))
    if byte_count == 0 or byte_count > PROJECT_INSTRUCTIONS_MAX_BYTES:
        raise ValueError("Host returned invalid project instruction entry size")
    content_hash = str(raw.get("content_hash") or "")
    expected_hash = f"sha256:{hashlib.sha256(content.encode('utf-8')).hexdigest()}"
    if content_hash != expected_hash:
        raise ValueError("Project instruction entry fingerprint mismatch")
    if int(raw.get("byte_count") or 0) != byte_count:
        raise ValueError("Project instruction entry byte count mismatch")
    depth = int(raw.get("depth") or 0)
    if depth < 0:
        raise ValueError("Host returned invalid project instruction depth")
    return {
        "relative_path": relative_path,
        "source_kind": str(raw.get("source_kind") or ""),
        "scope_root": str(raw.get("scope_root") or ""),
        "depth": depth,
        "content": content,
        "content_hash": content_hash,
        "byte_count": byte_count,
        "deprecated_source": bool(raw.get("deprecated_source")),
    }


def _load_v1_snapshot(payload: dict[str, Any]) -> ProjectInstructionsSnapshot:
    raw_entries = payload.get("entries")
    if not isinstance(raw_entries, list) or not raw_entries:
        raise ValueError("Host returned configured project instructions without entries")
    entries = tuple(_parse_entry(raw) for raw in raw_entries)
    if any(current["depth"] <= previous["depth"] for previous, current in zip(entries, entries[1:], strict=False)):
        raise ValueError("Host returned unordered project instruction chain")
    content = "\n\n".join(entry["content"] for entry in entries)
    byte_count = len(content.encode("utf-8"))
    if byte_count > PROJECT_INSTRUCTIONS_MAX_BYTES:
        raise ValueError("Host returned oversized project instruction chain")
    if str(payload.get("content") or "") != content:
        raise ValueError("Project instruction chain content mismatch")
    if int(payload.get("byte_count") or 0) != byte_count:
        raise ValueError("Project instruction chain byte count mismatch")
    member_id = str(payload.get("member_id") or "")
    index_revision, index_complete, index = _parse_index(payload)
    target_path = str(payload.get("target_path") or "")
    fingerprint = str(payload.get("fingerprint") or "")
    if fingerprint != _combined_fingerprint(member_id, target_path, entries):
        raise ValueError("Project instruction chain fingerprint mismatch")
    ruleset = _ruleset_fingerprint(member_id, entries)
    host_ruleset_revision = str(payload.get("ruleset_revision") or ruleset)
    if host_ruleset_revision != ruleset:
        raise ValueError("Project instruction ruleset revision mismatch")
    deepest = entries[-1]
    if str(payload.get("source_path") or "") != deepest["relative_path"]:
        raise ValueError("Project instruction source path mismatch")
    return {
        "schema_version": PROJECT_INSTRUCTIONS_SCHEMA_VERSION,
        "content": content,
        "fingerprint": fingerprint,
        "source_path": deepest["relative_path"],
        "source_kind": deepest["source_kind"],
        "byte_count": byte_count,
        "deprecated_source": any(entry["deprecated_source"] for entry in entries),
        "member_id": member_id,
        "member_name": str(payload.get("member_name") or ""),
        "target_path": target_path,
        "entries": entries,
        "ruleset_fingerprint": ruleset,
        "ruleset_revision": ruleset,
        "index_revision": index_revision,
        "index_complete": index_complete,
        "index": index,
    }


def _load_legacy_snapshot(payload: dict[str, Any]) -> ProjectInstructionsSnapshot:
    content = str(payload.get("content") or "")
    byte_count = len(content.encode("utf-8"))
    if byte_count == 0:
        return empty_project_instructions()
    if byte_count > PROJECT_INSTRUCTIONS_MAX_BYTES:
        raise ValueError("Host returned oversized project instructions")
    expected = f"sha256:{hashlib.sha256(content.encode('utf-8')).hexdigest()}"
    fingerprint = str(payload.get("fingerprint") or "")
    if fingerprint != expected:
        raise ValueError("Project instructions fingerprint mismatch")
    source_path = str(payload.get("source_path") or "")
    entry: ProjectInstructionEntry = {
        "relative_path": source_path,
        "source_kind": str(payload.get("source_kind") or ""),
        "scope_root": ".",
        "depth": 0,
        "content": content,
        "content_hash": fingerprint,
        "byte_count": byte_count,
        "deprecated_source": bool(payload.get("deprecated_source")),
    }
    return {
        "schema_version": 0,
        "content": content,
        "fingerprint": fingerprint,
        "source_path": source_path,
        "source_kind": entry["source_kind"],
        "byte_count": byte_count,
        "deprecated_source": entry["deprecated_source"],
        "member_id": "",
        "member_name": "",
        "target_path": "",
        "entries": (entry,),
        "ruleset_fingerprint": fingerprint,
        "ruleset_revision": fingerprint,
        "index_revision": "",
        "index_complete": True,
        "index": (),
    }


async def load_project_instructions(
    thread_id: str,
    *,
    member_id: str | None = None,
    target_path: str | None = None,
    tool_path: str | None = None,
    target_is_directory: bool = False,
    strict_transport: bool = False,
    external_baseline: bool = False,
    include_index: bool = False,
) -> ProjectInstructionsSnapshot:
    """Load one immutable Host-resolved instruction chain snapshot."""
    if not thread_id:
        return empty_project_instructions()
    try:
        proxy = RustSecurityProxy(config.rust_security_url)
        if member_id or target_path or tool_path or include_index:
            request: dict[str, object] = {"thread_id": thread_id}
            if member_id:
                request["member_id"] = member_id
            if target_path:
                request["target_path"] = target_path
                request["target_is_directory"] = target_is_directory
            if tool_path:
                request["tool_path"] = tool_path
                request["target_is_directory"] = target_is_directory
                request["external_baseline"] = external_baseline
            if include_index:
                request["include_index"] = True
            payload = await proxy.read_project_instructions(request)
        else:
            payload = await proxy.read_project_instructions(thread_id)
    except httpx.TransportError:
        if strict_transport:
            raise
        if include_index:
            # 全工作区索引在远端大目录下可能超时；规则链本身仍必须加载，索引标记为不完整。
            logger.warning("Project instruction index unavailable; loading rules without index", exc_info=True)
            snapshot = await load_project_instructions(
                thread_id,
                member_id=member_id,
                target_path=target_path,
                tool_path=tool_path,
                target_is_directory=target_is_directory,
                external_baseline=external_baseline,
            )
            snapshot["index_complete"] = False
            return snapshot
        # 启动/升级窗口内 Host 路由可能尚未就绪；明确记日志并按未配置处理，
        # 但绝不让 Agent 自行 read/search 回退发现。
        logger.warning("Project instructions route unavailable", exc_info=True)
        return empty_project_instructions()
    schema_version = int(payload.get("schema_version") or 0)
    if not payload.get("configured"):
        snapshot = empty_project_instructions()
        if schema_version == PROJECT_INSTRUCTIONS_SCHEMA_VERSION:
            snapshot["member_id"] = str(payload.get("member_id") or "")
            snapshot["member_name"] = str(payload.get("member_name") or "")
            snapshot["target_path"] = str(payload.get("target_path") or "")
            snapshot["ruleset_fingerprint"] = _ruleset_fingerprint(snapshot["member_id"], ())
            host_ruleset_revision = str(payload.get("ruleset_revision") or snapshot["ruleset_fingerprint"])
            if host_ruleset_revision != snapshot["ruleset_fingerprint"]:
                raise ValueError("Project instruction ruleset revision mismatch")
            snapshot["ruleset_revision"] = host_ruleset_revision
            (
                snapshot["index_revision"],
                snapshot["index_complete"],
                snapshot["index"],
            ) = _parse_index(payload)
        return snapshot
    if schema_version == PROJECT_INSTRUCTIONS_SCHEMA_VERSION:
        snapshot = _load_v1_snapshot(payload)
    elif schema_version == 0:
        snapshot = _load_legacy_snapshot(payload)
    else:
        raise ValueError("Unsupported project instruction snapshot schema")
    logger.info(
        "Project instructions loaded member=%s entries=%d bytes=%d fingerprint=%s",
        snapshot["member_id"],
        len(snapshot["entries"]),
        snapshot["byte_count"],
        snapshot["fingerprint"][:19],
    )
    return snapshot
