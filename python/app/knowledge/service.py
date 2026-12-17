"""`knowledge` 动作分发：工具层只调这里，这里不知道 LangChain 的存在。

返回值都是给模型的文本；可预期失败转成固定文案，意外异常只记异常类型，
不把异常文本（可能含 URL 或响应片段）带进日志或工具结果。
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any

from app.knowledge.client import StorageClient
from app.knowledge.constants import (
    ACTION_CREATE,
    ACTION_LIST,
    ACTION_OUTLINE,
    ACTION_READ,
    ACTION_RENAME,
    ACTION_RETRIEVE,
    ACTION_SEARCH,
    ACTION_UPDATE,
)
from app.knowledge.drive import is_drive_action, run_drive_action
from app.knowledge.drive_client import DriveClient
from app.knowledge.drive_constants import DRIVE_CLOUD_WRITE_ACTIONS
from app.knowledge.drive_writing import drive_write_preview
from app.knowledge.errors import KnowledgeError, KnowledgeErrorCode
from app.knowledge.reading import list_documents, list_libraries, outline, read_document, read_library, search
from app.knowledge.retrieval import retrieve
from app.knowledge.writing import create_document, preview_write, rename_document, update_document

logger = logging.getLogger(__name__)

READ_TARGET_REQUIRED = "read 需要 object_uuid（单篇）或 library_uuid（整库通读）其中之一"
READ_TARGET_AMBIGUOUS = "read 的 object_uuid（单篇）与 library_uuid（整库通读）只能给一个"
READ_LIBRARY_NO_SECTION = "整库通读不支持 section / section_index；要取某一节请用 object_uuid 单篇 read"


async def _dispatch(client: StorageClient, action: str, thread_id: str, args: Mapping[str, Any]) -> str:
    if is_drive_action(action):
        return await run_drive_action(DriveClient(client), action, thread_id, args)
    if action == ACTION_LIST:
        library = args.get("library_uuid")
        return await list_documents(client, str(library), args.get("page")) if library else await list_libraries(client)
    if action == ACTION_SEARCH:
        return await search(client, args.get("query"), args.get("library_uuid"), args.get("page"))
    if action == ACTION_RETRIEVE:
        return await retrieve(client, args)
    if action == ACTION_OUTLINE:
        return await outline(client, args.get("object_uuid"))
    if action == ACTION_READ:
        if args.get("object_uuid") and args.get("library_uuid"):
            raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, READ_TARGET_AMBIGUOUS)
        if args.get("object_uuid"):
            return await read_document(
                client,
                thread_id,
                args["object_uuid"],
                args.get("section"),
                args.get("offset"),
                section_index=args.get("section_index"),
            )
        if args.get("library_uuid"):
            if args.get("section") or args.get("section_index") is not None:
                raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, READ_LIBRARY_NO_SECTION)
            return await read_library(client, args["library_uuid"], args.get("offset"))
        raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, READ_TARGET_REQUIRED)
    if action == ACTION_CREATE:
        return await create_document(client, thread_id, args)
    if action == ACTION_UPDATE:
        return await update_document(client, thread_id, args)
    if action == ACTION_RENAME:
        return await rename_document(client, thread_id, args)
    raise KnowledgeError(KnowledgeErrorCode.INVALID_ARGUMENT, f"不支持的动作 {action}")


async def run_action(
    action: str,
    args: Mapping[str, Any],
    thread_id: str,
    *,
    client: StorageClient | None = None,
) -> str:
    """执行一个动作并返回给模型的文本。写动作的确认已由调用方完成。"""
    try:
        return await _dispatch(client or StorageClient(), action, thread_id, args)
    except KnowledgeError as error:
        return error.public_message()
    except Exception as error:
        logger.error("knowledge %s failed unexpectedly: %s", action, type(error).__name__)
        return KnowledgeError(KnowledgeErrorCode.UNAVAILABLE).public_message()


async def write_preview(
    args: Mapping[str, Any],
    thread_id: str,
    *,
    client: StorageClient | None = None,
) -> tuple[dict[str, Any] | None, str]:
    """确认卡预览：成功返回 ``(载荷, "")``，注定失败时返回 ``(None, 给模型的错误文本)``。"""
    try:
        if str(args.get("action") or "") in DRIVE_CLOUD_WRITE_ACTIONS:
            return await drive_write_preview(DriveClient(client or StorageClient()), thread_id, args), ""
        return await preview_write(client or StorageClient(), thread_id, args), ""
    except KnowledgeError as error:
        return None, error.public_message()
    except Exception as error:
        logger.error("knowledge write preview failed unexpectedly: %s", type(error).__name__)
        return None, KnowledgeError(KnowledgeErrorCode.UNAVAILABLE).public_message()
