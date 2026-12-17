"""知识库写动作：create / update / rename，以及 update / rename 确认卡的预览（接入方案 §4.2、§4.3）。

update 的写前规则：本对话必须先 read 过全文，提交前再取一次元数据，正文版本（`content_updated_at`）
与 read 时一致才提交。预览阶段先做同样的检查，注定失败的写不弹确认卡。
提交时把正文版本放进请求体 `expected_updated_at`，由后端在写入事务里判定（接口文档 §5.2）；
rename 带的是对象版本 `updated_at`。后端报版本冲突时不重试、不覆盖，丢掉读记录并要求重读。
内容未变的 update、同名 rename 不发请求，直接回报 ``unchanged``。
rename 也接受自建目录（知识库）；「文本知识库」容器目录是结构约定的一部分，本地拒绝改名。
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any

from app.knowledge.client import StorageClient
from app.knowledge.constants import (
    ACTION_RENAME,
    ACTION_UPDATE,
    FIELD_CONTENT_UPDATED_AT,
    FIELD_UPDATED_AT,
    KB_CONTAINER_NAME,
    OBJECT_KIND_DOC,
    OBJECT_KIND_FOLDER,
    OP_RENAME,
    OP_UPDATE_CONTENT,
)
from app.knowledge.diff import block_diff
from app.knowledge.errors import KnowledgeError, KnowledgeErrorCode
from app.knowledge.validation import require_body, require_name, require_uuid
from app.knowledge.versions import ReadVersion, read_versions

CONTAINER_RENAME_REFUSED = f"「{KB_CONTAINER_NAME}」是系统约定的容器目录，不能改名；只能重命名其下的知识库或文档"


def _dump(value: object) -> str:
    return json.dumps(value, ensure_ascii=False)


def _summary(data: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "object_uuid": data.get("uuid"),
        "name": data.get("name"),
        "kind": data.get("object_kind"),
        "library_uuid": data.get("parent_uuid"),
        "updated_at": data.get(FIELD_UPDATED_AT),
    }


async def _with_timestamp(client: StorageClient, object_uuid: str, data: Mapping[str, Any]) -> dict[str, Any]:
    """旧版后端 update_content 的返回不带 `updated_at`：缺失时取一次元数据补上，否则记下的版本必然对不上。"""
    merged = dict(data)
    if not merged.get(FIELD_UPDATED_AT):
        meta = await client.get_object(object_uuid)
        merged = {**meta, **{key: value for key, value in merged.items() if value is not None}}
        merged[FIELD_UPDATED_AT] = meta.get(FIELD_UPDATED_AT)
        merged[FIELD_CONTENT_UPDATED_AT] = meta.get(FIELD_CONTENT_UPDATED_AT)
    return merged


async def _editable_doc(client: StorageClient, object_uuid: str) -> dict[str, Any]:
    meta = await client.get_object(object_uuid)
    if meta.get("object_kind") != OBJECT_KIND_DOC:
        # 与后端「未找到可修改文档」同口径：不区分不存在与种类不符。
        raise KnowledgeError(KnowledgeErrorCode.NOT_FOUND)
    return meta


async def _renamable(client: StorageClient, object_uuid: str) -> dict[str, Any]:
    """rename 的目标：原生文档或自建目录。系统入口目录 / 非创建人由后端 403。"""
    meta = await client.get_object(object_uuid)
    kind = meta.get("object_kind")
    if kind == OBJECT_KIND_FOLDER and meta.get("name") == KB_CONTAINER_NAME:
        raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, CONTAINER_RENAME_REFUSED)
    if kind not in (OBJECT_KIND_DOC, OBJECT_KIND_FOLDER):
        raise KnowledgeError(KnowledgeErrorCode.NOT_FOUND)
    return meta


async def _checked_version(client: StorageClient, thread_id: str, object_uuid: str) -> tuple[ReadVersion, dict]:
    version = read_versions().get(thread_id, object_uuid)
    if version is None:
        raise KnowledgeError(KnowledgeErrorCode.READ_REQUIRED)
    meta = await _editable_doc(client, object_uuid)
    if not version.same_content_version(meta):
        read_versions().forget(thread_id, object_uuid)
        raise KnowledgeError(KnowledgeErrorCode.STALE_VERSION)
    return version, meta


async def create_document(client: StorageClient, thread_id: str, args: Mapping[str, Any]) -> str:
    library = require_uuid(args.get("library_uuid"), "library_uuid")
    name = require_name(args.get("name"))
    content = require_body(args.get("content"))
    data = await client.create_object(
        {"object_kind": OBJECT_KIND_DOC, "name": name, "parent_uuid": library, "content_md": content}
    )
    created = _summary(data)
    if created["object_uuid"]:
        # 自己刚建的文档视同已读，紧接着的 update 不必再 read 一遍。
        read_versions().remember(thread_id, str(created["object_uuid"]), ReadVersion.from_meta(data, name, content))
    return _dump({"created": created})


async def update_document(client: StorageClient, thread_id: str, args: Mapping[str, Any]) -> str:
    target = require_uuid(args.get("object_uuid"), "object_uuid")
    content = require_body(args.get("content"))
    version, meta = await _checked_version(client, thread_id, target)
    if content == version.content:
        # 内容未变不发请求：避免白白刷新 updated_at，让其他会话的读记录失效。
        return _dump({"updated": _summary(meta), "unchanged": True})
    payload = {"op": OP_UPDATE_CONTENT, "object_uuid": target, "content_md": content}
    try:
        # 只用正文版本作前提；后端没下发 content_updated_at 时不带（updated_at 会被改名推进，不能顺延）。
        data = await client.edit_document(payload, expected_updated_at=version.content_updated_at)
    except KnowledgeError as error:
        if error.code == KnowledgeErrorCode.STALE_VERSION:
            read_versions().forget(thread_id, target)
        raise
    data = await _with_timestamp(client, target, data)
    read_versions().remember(thread_id, target, ReadVersion.from_meta(data, version.name, content))
    return _dump({"updated": _summary(data), "unchanged": False})


async def rename_document(client: StorageClient, thread_id: str, args: Mapping[str, Any]) -> str:
    """重命名文档或自建目录，带上刚取到的 `updated_at` 作写入前提。"""
    target = require_uuid(args.get("object_uuid"), "object_uuid")
    name = require_name(args.get("name"))
    meta = await _renamable(client, target)
    if str(meta.get("name") or "") == name:
        return _dump({"renamed": _summary(meta), "unchanged": True})
    previous = read_versions().get(thread_id, target)
    payload = {"op": OP_RENAME, "object_uuid": target, "name": name}
    data = await client.edit_document(payload, expected_updated_at=str(meta.get(FIELD_UPDATED_AT) or ""))
    data = await _with_timestamp(client, target, data)
    if meta.get("object_kind") != OBJECT_KIND_DOC:
        return _dump({"renamed": _summary(data)})
    # 改名只推进 updated_at、正文与正文版本不变：改名前已读过全文（且正文未过期）就用新版本续上。
    if previous is not None and previous.same_content_version(meta):
        renewed = ReadVersion.from_meta(data, str(data.get("name") or name), previous.content)
        if not renewed.content_updated_at:
            renewed = ReadVersion(renewed.updated_at, renewed.name, renewed.content, previous.content_updated_at)
        read_versions().remember(thread_id, target, renewed)
    else:
        read_versions().forget(thread_id, target)
    return _dump({"renamed": _summary(data)})


async def preview_write(client: StorageClient, thread_id: str, args: Mapping[str, Any]) -> dict[str, Any]:
    """确认卡展示载荷。只读不写；校验失败抛 `KnowledgeError`（调用方据此不弹卡、直接回执）。"""
    action = str(args.get("action") or "")
    target = require_uuid(args.get("object_uuid"), "object_uuid")
    if action == ACTION_RENAME:
        new_name = require_name(args.get("name"))
        meta = await _renamable(client, target)
        return {
            "action": action,
            "object_uuid": target,
            "object_kind": meta.get("object_kind"),
            "old_name": str(meta.get("name") or ""),
            "new_name": new_name,
        }
    if action != ACTION_UPDATE:
        raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, f"不支持的写动作 {action}")
    content = require_body(args.get("content"))
    version, meta = await _checked_version(client, thread_id, target)
    diff = block_diff(version.content, content)
    return {
        "action": action,
        "object_uuid": target,
        "name": str(meta.get("name") or version.name),
        "before_chars": len(version.content),
        "after_chars": len(content),
        "hunks": [
            {
                "before": hunk.before,
                "after": hunk.after,
                "before_truncated": hunk.before_truncated,
                "after_truncated": hunk.after_truncated,
            }
            for hunk in diff.hunks
        ],
        "omitted_hunks": diff.omitted_hunks,
    }
